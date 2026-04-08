"use strict";
const table = "favorites";
module.exports = {
  up: (queryInterface, Sequelize) => {
    return queryInterface.createTable(table, {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      fullName: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      phoneNumber: {
        allowNull: false,
        type: Sequelize.STRING,
      },
      countryIso:{
        allowNull: true,
        type: Sequelize.STRING(2),
      },
      providerCode:{
        allowNull: true,
        type: Sequelize.STRING(10),
      },
      fkUserId: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
      archive: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue:false
      },
      createdAt: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
      updatedAt: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
    });
  },
  down: (queryInterface) => {
    return queryInterface.dropTable(table);
  },
};
