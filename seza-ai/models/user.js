("use strict");
const moment = require("moment");

module.exports = (sequelize, DataTypes) => {
  const User = sequelize.define(
    "users",
    {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: DataTypes.INTEGER,
      },
      fullName: {
        type: DataTypes.STRING,
        allowNull: true,
      },
      phoneNumber: {
        allowNull: true,
        unique: true,
        type: DataTypes.STRING,
      },
      email: {
        allowNull: true,
        unique: true,
        type: DataTypes.STRING,
      },
      firebaseId: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true,
      },
      dob: {
        allowNull: true,
        type: DataTypes.INTEGER,
      },
      profileImageUrl: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      stripeCustomerId: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      country: {
        type: DataTypes.STRING,
        allowNull: true,
      },
      isSubscribed: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue:false
      },
      archive: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue:false
      },
      createdAt: {
        allowNull: false,
        type: DataTypes.INTEGER,
      },
      updatedAt: {
        allowNull: false,
        type: DataTypes.INTEGER,
      }
    },
    {}
  );
  User.beforeCreate((user) => {
    user.dataValues.createdAt = moment().utc().unix();
    user.dataValues.updatedAt = moment().utc().unix();
  });
  User.beforeUpdate((user) => {
    user.dataValues.updatedAt = moment().utc().unix();
  });
  User.createOne = async (userData) => {
    return  User.create(userData);
  };
  User.updateOne = async (userId ,userData) => {
    return  User.update(userData,{
      where:{
        id:userId
      },
      silent:true,
    });
  };
  User.get = async (id, attributes) => {
    return await User.findOne({
      attributes: attributes,
      where: {
        id,
        archive: false,
      },
    });
  };
  User.getByCondition = async (whereCondition, attributes) => {
    return await User.findOne({
      attributes: attributes,
      where: whereCondition
    });
  };
  return User;
};
